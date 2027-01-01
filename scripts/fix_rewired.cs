using System;
using System.Linq;
using Mono.Cecil;
using Mono.Cecil.Cil;

static class FixRewired
{
	static bool Forwards(MethodDefinition stub, MethodDefinition target) =>
		stub.Body.Instructions.All(i => i.OpCode.Name.StartsWith("ldarg") || i.OpCode == OpCodes.Ret || i.OpCode == OpCodes.Nop
			|| (i.OpCode == OpCodes.Callvirt || i.OpCode == OpCodes.Call) && ((MethodReference)i.Operand).Resolve() == target);

	static int Main(string[] args)
	{
		int count = 0;
		var resolver = new DefaultAssemblyResolver();
		resolver.AddSearchDirectory(args[1]);
		using (var library = AssemblyDefinition.ReadAssembly(args[0], new ReaderParameters { ReadWrite = true, InMemory = true, AssemblyResolver = resolver }))
		{
			foreach (var type in library.MainModule.GetTypes())
			{
				foreach (var stub in type.Methods.Where(m => m.HasOverrides))
				{
					foreach (var target in stub.Overrides.ToArray())
					{
						if (target.DeclaringType.Resolve()?.IsInterface != false) continue;
						var twin = type.Methods.FirstOrDefault(m => m != stub && m.IsVirtual && !m.IsNewSlot && m.Name == target.Name
							&& m.Parameters.Select(p => p.ParameterType.FullName).SequenceEqual(target.Parameters.Select(p => p.ParameterType.FullName)));
						if (twin == null) continue;
						if (!Forwards(stub, twin))
						{
							Console.WriteLine($"{stub.FullName} does something of its own");
							return 1;
						}
						stub.Overrides.Remove(target);
						count++;
					}
				}
			}
			library.Write(args[0]);
		}
		Console.WriteLine($"{count} double overrides removed");
		return count > 0 ? 0 : 1;
	}
}
